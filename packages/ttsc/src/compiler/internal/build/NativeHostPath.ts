/**
 * Deferred barrel for the modules that build a native host from Go source and
 * load the plugins it runs. `loadNativeHostPath` loads it on the first project
 * that has a plugin or asks a native host, so a build by the installed compiler
 * alone never pays the module load cost of the Go build chain.
 */
export { compileProjectInMemory } from "../compileProjectInMemory";
export { loadProjectPlugins } from "../../../plugin/internal/load/loadProjectPlugins";
export { CompilerTarget } from "../../../plugin/internal/source/CompilerTarget";
export { pluginSourceStateHolds } from "../../../plugin/internal/source/pluginSourceStateHolds";
