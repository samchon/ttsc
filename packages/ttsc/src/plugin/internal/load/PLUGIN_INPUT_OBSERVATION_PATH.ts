import { packagedLauncherPath } from "../../../compiler/internal/packagedLauncherPath";

/**
 * The owning runtime's observation status module, shared with isolated writers.
 *
 * The `ttsx` runtime hooks arm the compiled module in the package's `lib` tree,
 * so the evaluator must read that same instance even when ttsc itself runs from
 * its authored sources.
 *
 * The path lives in a module of its own because resolving it walks to the
 * package root. Only the descriptor shims embed it, so the runtime hooks that
 * share the resolution recorder never load the compiler path helpers or pay for
 * that walk.
 */
export const PLUGIN_INPUT_OBSERVATION_PATH: string = packagedLauncherPath(
  "internal",
  "runtime",
  "PluginDescriptorInputObservation.js",
);
