/**
 * Load the modules that only a native host needs, on first demand.
 *
 * WARNING (samchon/ttsc#2350): every `ttsx` and `ttsc/register` start loaded
 * and compiled the plugin loader and the whole Go build chain behind it, also
 * for a project without plugins and for a run with nothing to compile. The
 * build modules therefore reach them only through this function. A static
 * import of one of them brings the cost back to every start.
 *
 * @evidence contracts/common.md#principled-implementation The module system runs a module once and answers later calls from its cache, so the first caller that needs a native host decides when the chain loads.
 * @evidence contracts/common.md#clear-and-simple-design One function and one barrel hold the boundary, as RuntimeBuildPath does for the runtime hooks; callers name the member they use.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The same modules serve every project with plugins; no project or plugin name selects them.
 * @evidence contracts/common.md#meaningful-documentation The warning states the cost and what brings it back.
 * @evidence contracts/portability.md#os-neutral-implementation The relative specifier is resolved by the module loader that loaded this file.
 * @evidence contracts/performance.md#efficient-algorithms The first call loads the chain, and each later one is a cache lookup by resolved path.
 * @evidence contracts/performance.md#reuse-equivalent-work The loader's module cache keeps the single instance.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The modules stay for the process lifetime, as statically imported ones do.
 */
export function loadNativeHostPath(): typeof import("./NativeHostPath") {
  const loaded: typeof import("./NativeHostPath") = require("./NativeHostPath");
  return loaded;
}
