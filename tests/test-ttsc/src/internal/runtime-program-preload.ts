import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";

import type { AuthoredCompiler } from "./AuthoredCompiler";

/**
 * Turns this thread into a process of the ttsx runtime.
 *
 * A process of a run preloads the packed runtime. This preload does the same
 * with the authored one, answers its compiler by `AuthoredCompiler` and then
 * takes the unit loader away. What the program loads from here on is resolved
 * and served by Node and the runtime alone.
 *
 * Every thread below the program inherits the preload. Only the program's own
 * carries its data; a thread the runtime starts to ask Node something is left
 * alone.
 */
const data = workerData as { ttsxProgram?: string } | null;
if (typeof data?.ttsxProgram === "string") become(data.ttsxProgram);

function become(root: string): void {
  const at = (file: string): string =>
    path.resolve(__dirname, "../../../..", file);
  const runtime = createRequire(
    at("packages/ttsc/src/launcher/internal/runtime/installRuntimeHooks.ts"),
  );
  const loader = runtime(at("config/register-unit-loader.mjs")) as {
    hooks: { deregister(): void };
  };
  const { installRuntimeHooks } = runtime(
    "./installRuntimeHooks",
  ) as typeof import("../../../../packages/ttsc/src/launcher/internal/runtime/installRuntimeHooks");
  const { RegisteredRuntime } = runtime(
    "../RegisteredRuntime",
  ) as typeof import("../../../../packages/ttsc/src/launcher/internal/RegisteredRuntime");
  const { AuthoredCompiler: Compiler } = runtime(
    at("tests/test-ttsc/src/internal/AuthoredCompiler.ts"),
  ) as { AuthoredCompiler: typeof AuthoredCompiler };
  const { PluginDescriptorInputRecorder } = runtime(
    "./PluginDescriptorInputRecorder",
  ) as typeof import("../../../../packages/ttsc/src/launcher/internal/runtime/PluginDescriptorInputRecorder");
  const { PluginDescriptorInputReport } = runtime(
    "./PluginDescriptorInputReport",
  ) as typeof import("../../../../packages/ttsc/src/launcher/internal/runtime/PluginDescriptorInputReport");
  const { PluginDescriptorInputObservation } = runtime(
    "./PluginDescriptorInputObservation",
  ) as typeof import("../../../../packages/ttsc/src/launcher/internal/runtime/PluginDescriptorInputObservation");
  // Cache the runtime's deferred modules while the unit loader can still
  // compile them. Otherwise the runtime tries to compile its own build
  // helpers as part of the program (#3286, #3308).
  runtime("./RuntimeBuildPath");
  runtime("./RuntimeServePath");
  runtime("../../../compiler/internal/build/NativeHostPath");
  runtime("../../../compiler/internal/build/RuntimeBuildInputs");
  runtime("../../../compiler/internal/build/runExternalEmitProvenance");
  runtime("../../../plugin/internal/load/createResolutionInputRecorder");
  const compiler = new Compiler(root, true);

  // The unit loader maps error stacks. The runtime has to ask for that itself.
  process.setSourceMapsEnabled(false);

  for (const extension of [".ts", ".tsx", ".cts", ".mts"])
    delete runtime.extensions[extension];
  if (
    process.env.TTSX_RUNTIME_MANIFEST === undefined &&
    process.env.TTSC_PLUGIN_DESCRIPTOR_LOAD !== "1"
  ) {
    // The program was started by `ttsc/register`. The evaluator of a plugin
    // descriptor has the hooks alone, and no run behind them.
    const registered = new RegisteredRuntime();
    process.once("exit", (code) => registered.finish(code));
    installRuntimeHooks({
      prepareEntry: (filename) => registered.prepareEntry(filename),
      onDependencyCompile: (tsconfig) => registered.compileDependency(tsconfig),
    });
  } else installRuntimeHooks();
  loader.hooks.deregister();

  // The last registered hooks run first, so every compile of the runtime
  // happens inside this one.
  const answer = <T>(task: () => T): T => {
    try {
      return compiler.run(task);
    } finally {
      for (const { args } of compiler.taken())
        parentPort!.postMessage({ command: args });
    }
  };
  registerHooks({
    load: (url, context, next) => answer(() => next(url, context)),
    resolve: (specifier, context, next) =>
      answer(() => next(specifier, context)),
  });
  Object.assign(globalThis, {
    // Ends the report of a descriptor evaluation and returns what it holds.
    descriptorInputs: () => {
      const recorded = PluginDescriptorInputRecorder.finish();
      PluginDescriptorInputReport.finish();
      // The snapshot compiles the served sources once more to prove them.
      const observation = answer(() =>
        PluginDescriptorInputObservation.snapshot(),
      );
      return {
        ...observation,
        complete: observation.complete && recorded.complete,
      };
    },
    report: (value: unknown) => parentPort!.postMessage({ report: value }),
  });
}
