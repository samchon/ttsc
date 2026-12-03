/**
 * Public entry of `ttsc/plugin-source`.
 *
 * A plugin's binary is keyed on its Go source and the environment it is built
 * in, and a transform envelope reports the state of every source directory its
 * binaries were built from
 * (`ITtscCompilerTransformation.ISuccess.pluginSources`). A consumer that
 * caches the output, as `@ttsc/unplugin` does, proves that state with the rule
 * the build itself applied rather than a copy of it: the state of a source
 * directory, the files and digest of its sources within that state, which of
 * its subdirectories the state passes over and which paths below it an observer
 * must hear, and the ttsc and TypeScript-Go versions every build is keyed on,
 * which name output kept beyond the process that produced it. This barrel is
 * the one module path such a consumer imports, so the implementation keeps one
 * declaration per file. Consumers also share the compiler's physical host-input
 * identity rule through this entry.
 */
export { realpathHostInput } from "../plugin/internal/load/realpathHostInput";
export * from "../plugin/internal/source/CompilerTarget";
export * from "../plugin/internal/source/IPluginSourceListing";
export * from "../plugin/internal/source/collectPluginSourceFiles";
export * from "../plugin/internal/source/pluginBuildVersions";
export * from "../plugin/internal/source/pluginSourceCovers";
export * from "../plugin/internal/source/pluginSourceDirectoryEvidence";
export * from "../plugin/internal/source/pluginSourceFilesSignature";
export * from "../plugin/internal/source/pluginSourceProofStorage";
export * from "../plugin/internal/source/pluginSourceDigest";
export * from "../plugin/internal/source/pluginSourceState";
export * from "../plugin/internal/source/pluginSourceStateHolds";
export * from "../plugin/internal/source/processPluginBuildEnvironment";
export * from "../plugin/internal/source/projectClockReferences";
export * from "../plugin/internal/source/provenPluginSourceDigest";
export * from "../plugin/internal/source/PluginBuildEnvironmentReadings";
export * from "../plugin/internal/source/PluginBuildEnvironmentWitness";
export * from "../plugin/internal/source/prunesPluginSourceDirectory";
