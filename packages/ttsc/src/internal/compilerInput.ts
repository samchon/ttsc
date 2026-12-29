/**
 * Shared compiler input readers used by ttsx and the bundler adapters, and the
 * rules that decide which part of an input a compiler result depends on.
 */
export * from "../compiler/internal/build/runtimeBuildEnvironment";
export * from "../compiler/internal/input/EnvironmentInputDigests";
export * from "../compiler/internal/input/compilerIncludeDirectories";
export * from "../compiler/internal/input/compilerInputTextHash";
export * from "../compiler/internal/input/environmentInputMismatch";
export * from "../compiler/internal/input/isCompilerDirectoryLinkList";
export * from "../compiler/internal/input/listCompilerEntries";
export * from "../compiler/internal/input/nativeInputPredicateState";
export * from "../compiler/internal/input/nativeCompilerInputFilesystem";
export * from "../compiler/internal/input/nativeEnvironmentName";
export * from "../compiler/internal/input/packageManifestProjection";
export * from "../compiler/internal/input/windowsEnvironmentNames";
export * from "../plugin/internal/load/DiscoveryManifestProjection";
