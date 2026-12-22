/**
 * Deferred barrel for the modules that serve a checked entry build's emit:
 * finding the build that owns a source, reading its output and deciding the
 * module format it loads in. A warm run serves every module of its entry
 * project through these alone, so loading them must not load the build chain of
 * `RuntimeBuildPath` (`runBuild`, the plugin loader, the compiler spawn): that
 * graph cost each warm run's process about 0.3 s before its first module ran.
 */
export { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
export { PluginLoadAnswers } from "../../../plugin/internal/source/PluginLoadAnswers";
export { RuntimeEntrySources } from "./RuntimeEntrySources";
export { RuntimeManifestRegistry } from "./RuntimeManifestRegistry";
export { RuntimeModuleFormat } from "./RuntimeModuleFormat";
export { RuntimeProjectOwnership } from "./RuntimeProjectOwnership";
