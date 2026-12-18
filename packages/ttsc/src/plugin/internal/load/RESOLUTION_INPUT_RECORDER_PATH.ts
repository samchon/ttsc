import path from "node:path";

import { packagedLauncherPath } from "../../../compiler/internal/packagedLauncherPath";

/**
 * The absolute path of the module resolution input recorder
 * (`driver/resolutioninputs/recorder.cjs`), the one file that owns which inputs
 * a resolution read.
 *
 * The recorder lives beside the Go package that embeds it, so a Go plugin's
 * config loader and ttsc's own evaluators share it rather than copy it. The
 * package ships `driver`, so the path holds wherever ttsc is installed. An
 * evaluator that runs in a clean process of its own requires it by this path.
 */
export const RESOLUTION_INPUT_RECORDER_PATH: string = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "driver",
  "resolutioninputs",
  "recorder.cjs",
);

/**
 * The owning runtime's observation status module, shared with isolated writers.
 *
 * The `ttsx` runtime hooks arm the compiled module in the package's `lib` tree,
 * so the evaluator must read that same instance even when ttsc itself runs from
 * its authored sources.
 */
export const PLUGIN_INPUT_OBSERVATION_PATH: string = packagedLauncherPath(
  "internal",
  "runtime",
  "PluginDescriptorInputObservation.js",
);

/** Compiled trusted-preload graph helper shared with the isolated CJS evaluator. */
export const TRUSTED_PRELOAD_GRAPH_PATH: string = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "lib",
  "internal",
  "TrustedPreloadGraph.js",
);
